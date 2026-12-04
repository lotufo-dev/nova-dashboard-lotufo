/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// o vitest entrega CSS vazio (mesmo com ?raw): le o arquivo do disco (o vitest roda na pasta frontend)
const ler = (nome: string) => readFileSync(join(process.cwd(), "src", nome), "utf8");
const taInicioCss = ler("ta-inicio.css");
const matrizCss = ler("resumoMatriz.css");
const tokensCss = ler("tokens.css");
const medicaoPagina = ler("MedicaoPagina.tsx");

// B-13 (10/10/2026): no celular (375 px) o valor do Inicio quebrava no meio ("…276,8 / 5") e o titulo da medicao
// virava "Es…". O jsdom nao mede layout: aqui so' a presenca das regras; a medida foi conferida com Playwright.
function blocoMedia(css: string, largura: number): string {
  const i = css.indexOf(`@media (max-width: ${largura}px)`);
  if (i < 0) return "";
  let nivel = 0;
  for (let j = css.indexOf("{", i); j < css.length; j++) {
    if (css[j] === "{") nivel++;
    else if (css[j] === "}" && --nivel === 0) return css.slice(i, j + 1);
  }
  return "";
}

describe("celular", () => {
  it("Início (TA): abaixo de 640 px os cartões empilham, os vencimentos viram lista e nada alarga a página", () => {
    const bloco = blocoMedia(taInicioCss, 639);
    expect(bloco).toMatch(/\.ta \.ta-venc td\.ta-venc__obra, \.ta \.ta-venc td\.ta-venc__orgao\s*\{\s*display:\s*none/);
    expect(bloco).toMatch(/\.ta \.ta-venc tr\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto/);
    expect(bloco).toMatch(/\.ta \.ta-venc thead\s*\{[^}]*clip-path:\s*inset\(50%\)/);
    expect(taInicioCss).toMatch(/\.ta \.ta-metricas\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(taInicioCss).toMatch(/\.ta \.ta-esq\s*\{[^}]*min-width:\s*0/);
    expect(taInicioCss).toMatch(/\.ta \.ta-metrica__valor\s*\{[^}]*white-space:\s*nowrap/);
  });

  it("Matriz do Resumo das medições (#805): a célula atrasada leva a marca", () => {
    expect(matrizCss).toMatch(/\.rdm-matriz__celula--atrasado::after\s*\{[^}]*content:\s*var\(--etapa-atrasado-marca\)/);
    expect(tokensCss).toMatch(/--etapa-atrasado-marca:\s*"!"/);
  });

  it("Resumo das medições (#659, desde 19/11/2026 #805): a matriz cabe na largura do painel e, em painel estreito, o nome da obra sobe para a própria linha", () => {
    // 12 colunas que encolhem (minmax(0, 1fr)) ao lado do nome, que tambem encolhe: nenhuma largura fixa empurra a
    // pagina. #721: o container e' o painel, e a largura do nome vem de tokens.css
    expect(matrizCss).toMatch(/\.rdm-matriz\s*\{[^}]*container-type:\s*inline-size/);
    expect(matrizCss).toMatch(/\.rdm-matriz__linha\s*\{[^}]*grid-template-columns:\s*minmax\(0, var\(--largura-nome-obra\)\) repeat\(12, minmax\(0, 1fr\)\)/);
    expect(matrizCss).toMatch(/\.rdm-matriz__obra\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere/);
    const bloco = matrizCss.slice(matrizCss.indexOf(".rdm-matriz__celula--atrasado {"));
    expect(bloco).toMatch(/@container \(max-width:\s*\d+px\)\s*\{\s*\.rdm-matriz__linha\s*\{\s*grid-template-columns:\s*repeat\(12, minmax\(0, 1fr\)\)/);
    expect(bloco).toMatch(/\.rdm-matriz__obra\s*\{\s*grid-column:\s*1 \/ -1/);
  });

  it("Medição (#925): a faixa quebra a linha, o lado desce para baixo do passo e as abas dos passos viram grade", () => {
    // a pagina da medicao no kit: a faixa do alto (passo, totais e o menu das excecoes) quebra em vez de alargar; a
    // grade 8 + 4 so' a partir de 1280 px (abaixo disso o Resumo e a Linha do tempo descem para baixo do passo)
    expect(medicaoPagina).toContain('aria-label="Situação da medição"');
    expect(medicaoPagina).toContain("k-pilha k-pilha--linha k-pilha--separada");
    expect(medicaoPagina).toContain("k-grade k-grade--principal");
    const kit = ler("kit.css");
    expect(kit).toMatch(/\.k-pilha--linha\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(kit).toMatch(/@media \(min-width: 1280px\)\s*\{[^@]*\.k-grade--principal[^{]*\{[^}]*repeat\(12, minmax\(0, 1fr\)\)/);
    expect(kit).toMatch(/\.k-grade\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
    // as abas dos passos: abaixo de 768 px, 3 por linha; abaixo de 640 px, 2 (nada rola para o lado)
    const css = ler("medicao.css");
    expect(blocoMedia(css, 767)).toMatch(/\.medicao-pagina \.k-passos__lista\s*\{[^}]*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
    expect(css).toMatch(/@media \(max-width: 639px\)\s*\{\s*\.medicao-pagina \.k-passos__lista\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  });

  it("Topo (issue #13): a meta cede com reticências e o topo não alarga a página em 375 px", () => {
    expect(tokensCss).toMatch(/\.topbar__linha > \.topbar__meta\s*\{[^}]*min-width:\s*12ch;[^}]*white-space:\s*nowrap;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis/);
    expect(tokensCss).toMatch(/\.topbar__trilha, \.topbar__linha\s*\{[^}]*min-width:\s*0/);
    expect(tokensCss).toMatch(/\.topbar__titulo\s*\{[^}]*min-width:\s*0[^}]*text-overflow:\s*ellipsis/);
    expect(tokensCss).toMatch(/\.topbar\s*\{[^}]*width:\s*100%/);
    // a barra do topo leva o caminho da página (#814): ele corre como texto, o que não cabe desce para a linha de
    // baixo e a barra cresce em vez de alargar a página; o nome mais largo que a barra quebra por dentro
    expect(tokensCss).toMatch(/\.topo\s*\{[^}]*min-height:\s*var\(--altura-topo\)/);
    expect(tokensCss).toMatch(/\.caminho\s*\{[^}]*min-width:\s*0/);
    expect(tokensCss).toMatch(/\.caminho ol\s*\{[^}]*display:\s*block/);
    expect(tokensCss).toMatch(/\.caminho__trecho > a,[^{]*\{[^}]*display:\s*inline-block;\s*max-width:\s*100%;\s*white-space:\s*normal;\s*overflow-wrap:\s*anywhere/);
    expect(tokensCss).not.toMatch(/\.caminho[^{]*\{[^}]*text-overflow/);
    // o nome quebra nos espaços, e não em qualquer letra: a regra do caminho de PASTA (Minha conta) vale só no <code>
    expect(tokensCss).toMatch(/(^|\n)code\.caminho\s*\{\s*word-break:\s*break-all/);
    expect(tokensCss).not.toMatch(/(^|[\n,}]\s*)\.caminho[^{,]*\{[^}]*word-break/);
    expect(blocoMedia(tokensCss, 767)).toMatch(/\.abas\s*\{[^}]*overflow-x:\s*auto/);
    expect(blocoMedia(tokensCss, 767)).toMatch(/\.topo\s*\{[^}]*padding:\s*var\(--espaco-pp\) var\(--espaco-pp\) var\(--espaco-pp\) var\(--espaco-m\)/);
    // no celular os trechos de antes vão numa linha pequena e o título desce para a de baixo
    expect(blocoMedia(tokensCss, 767)).toMatch(/\.caminho__trecho \+ \.caminho__trecho--titulo::before\s*\{[^}]*content:\s*"\\A"/);
    // no celular o respiro lateral encolhe para 16 px
    expect(blocoMedia(tokensCss, 900)).toMatch(/\.topbar, \.pagina\s*\{[^}]*padding-left:\s*16px/);
  });
});
