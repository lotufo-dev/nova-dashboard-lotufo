// Acabamento por tela (#1012): o que a passada conferiu e não pode voltar. A conferência na tela aberta é a da prova
// (`scripts/prova/auditoria.mjs`: contraste, uma ação principal por área, itálico solto e botão fora do kit); aqui ficam
// as regras de folha que a sustentam.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ler = (nome: string) => readFileSync(join(process.cwd(), "src", nome), "utf8");
const kit = ler("kit.css");

/** O valor hexadecimal de uma variável do :root de kit.css. */
function cor(nome: string): string {
  const m = kit.match(new RegExp(`${nome}:\\s*(#[0-9a-f]{6})`, "i"));
  if (!m) throw new Error(`${nome} não está no kit.css`);
  return m[1];
}

/** Razão de contraste da WCAG 2.1 entre duas cores #rrggbb. */
function contraste(a: string, b: string): number {
  const luz = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map(i => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [l1, l2] = [luz(a), luz(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

describe("acabamento por tela (#1012)", () => {
  it("o título da TA quebra em linhas equilibradas", () => {
    expect(ler("ta-casca.css")).toMatch(/\.ta :where\(h1[^{]*\{[^}]*text-wrap:\s*balance/);
  });

  it("o que a página traz para a vista para abaixo da barra presa no alto", () => {
    // com 16 px, a recusa trazida para a vista parava atrás dela (77 px no computador)
    const folga = kit.match(/html:has\(\.k-casca__topo\) \{ scroll-padding-top: (\d+)px; \}/)?.[1];
    expect(Number(folga)).toBeGreaterThan(77);
    // a folga e' da pagina: a que a peca pusesse no alto se somaria, e a recusa pararia a 192 px da borda
    for (const arquivo of readdirSync(join(process.cwd(), "src")).filter(f => f.endsWith(".css"))) {
      const altas = [...ler(arquivo).matchAll(/scroll-margin(?:-block|-top)?:\s*(\d+)px/g)].filter(m => Number(m[1]) >= 77);
      expect([arquivo, altas.map(m => m[0])]).toEqual([arquivo, []]);
    }
  });

  it("a letra de apoio não fica abaixo de 4,5:1 no fundo da linha vermelha", () => {
    // o cinza-500 do apoio passa no branco e não passa no vermelho-50 da linha --ruim; lá ele sobe a cinza-700
    expect(contraste(cor("--ta-cinza-500"), "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contraste(cor("--ta-cinza-500"), cor("--ta-vermelho-50"))).toBeLessThan(4.5);
    expect(contraste(cor("--ta-cinza-700"), cor("--ta-vermelho-50"))).toBeGreaterThanOrEqual(4.5);
    const linhaRuim = kit.match(/\.k-tabela__linha--ruim :is\(([^)]*(?:\([^)]*\))?[^)]*)\)\s*\{\s*color:\s*var\(--ta-cinza-700\)/);
    expect(linhaRuim?.[1]).toContain(".k-parada__apoio");
    expect(ler("documentos.css")).toMatch(/\.k-tabela__linha--ruim \.doc-emissor\s*\{\s*color:\s*var\(--ta-cinza-700\)/);
  });

  it("a lista que ainda confere também não: na linha vermelha o cinza de relendo é o 700", () => {
    const regra = kit.match(/([^{}]*\.k-tabela__linha--ruim[^{}]*)\{\s*color:\s*var\(--ta-cinza-700\);\s*\}/g)?.find(r => r.includes('[data-estado~="relendo"] .k-tabela'));
    expect(regra).toContain(".k-tabela__linha--ruim > *");
    expect(regra).toContain(":is(.k-tabela__titulo, .k-tabela__numero, .k-tabela__sub)");
  });

  it("nenhuma folha de tela da TA usa itálico", () => {
    // itálico só com motivo: o editor do corpo do e-mail (comando do usuário) não está em folha
    for (const folha of ["kit.css", "ta-casca.css", "ta-obra.css", "ta-obras.css", "ta-processo.css", "ta-siga.css", "medicao.css",
      "documentos.css", "financeiro.css", "licitacoes.css", "medicaoNova.css", "medicoesLista.css", "enviarNota.css"]) {
      expect(ler(folha), folha).not.toMatch(/font-style:\s*italic/);
    }
  });
});

describe("cantos concêntricos (#1012)", () => {
  it("a seta do período leva o canto da moldura menos a folga (10 − 3 − 1 = 6)", () => {
    expect(kit).toMatch(/\.k-periodo\s*\{[^}]*padding:\s*0 3px;[^}]*border:\s*1px solid/);
    expect(kit).toMatch(/\.k-periodo\s*\{[^}]*border-radius:\s*var\(--ta-raio-10\)/);
    expect(kit).toMatch(/\.k-periodo:not\(\.k-periodo--titulo\) > \.k-periodo__passo\s*\{\s*border-radius:\s*var\(--ta-raio-6\)/);
  });
});

describe("área de toque do link", () => {
  // na célula estreita os dois ficam um embaixo do outro, e os 40 px do segundo cobriam o primeiro: "Ofício" baixava a planilha
  it("dois links na mesma célula da tabela não se cobrem; o que está sozinho guarda os 40 px", () => {
    const semArea = [...kit.matchAll(/^([^\n{]*\.k-link[^\n{]*)::before \{ content: none; \}/gm)].map(m => m[1]);
    const tabela = document.createElement("table");
    tabela.className = "k-tabela";
    tabela.innerHTML = '<tr><td><a class="k-link">Ofício</a><span></span> · <a class="k-link">Planilha</a><span></span></td><td><a class="k-link">Abrir</a><span></span></td></tr>';
    const perde = (a: Element) => semArea.some(s => a.matches(s));
    expect([...tabela.querySelectorAll("a")].map(a => [a.textContent, perde(a)])).toEqual([["Ofício", true], ["Planilha", true], ["Abrir", false]]);
  });
});

describe("lista solta que rola", () => {
  it("a opção não encolhe quando a lista tem altura máxima: a lista rola e a segunda linha não sobe na opção de baixo", () => {
    expect(kit).toMatch(/\.k-lista-solta__item\s*\{[^}]*flex-shrink:\s*0/);
  });
});

describe("o esqueleto não pisca", () => {
  const ESPERA = "k-esqueleto-espera 0s linear var(--k-espera-esqueleto) both";
  it("a barra, o gráfico e o número carregando só aparecem se a leitura passar de 300 ms", () => {
    expect(kit).toMatch(/--k-espera-esqueleto:\s*300ms;/);
    expect(kit).toContain("@keyframes k-esqueleto-espera { from { visibility: hidden; } }");
    const regra = (seletor: string) => { const i = kit.indexOf(`\n${seletor}`); return kit.slice(i, kit.indexOf("}", i)); };
    for (const seletor of [".k-esqueleto {", ".k-esqueleto-grafico {", '.k-numero[data-estado~="carregando"] .k-numero__valor, .k-numeros']) {
      expect(regra(seletor), seletor).toContain(ESPERA);
    }
  });
});

describe("o texto só para o leitor de tela", () => {
  // o "Carregamento concluído." mora no <body>, fora da raiz .ta: sem letra propria ele herda a Archivo, e o navegador baixa 90 KB dela na
  // primeira visita por um texto que ninguem ve'
  it("usa a letra que a tela já baixou", () => {
    expect(kit).toMatch(/\n\.k-so-leitor \{[^}]*font-family: var\(--ta-fonte\);/);
  });
});
